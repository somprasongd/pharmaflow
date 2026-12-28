package files

import (
	"bytes"
	"context"
	"errors"
	"io"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// stuck is a file whose sender stops before the first byte, until goOn is closed.
type stuck struct {
	begun chan<- struct{}
	goOn  <-chan struct{}
	io.Reader
}

func (s stuck) Read(p []byte) (int, error) {
	select {
	case <-s.goOn:
	default:
		s.begun <- struct{}{}
		<-s.goOn
	}
	return s.Reader.Read(p)
}

// Many pictures of products load at once in a list, and none of that may keep a logo or a prescription waiting.
func TestPicturesHavePlacesOfTheirOwn(t *testing.T) {
	s, _ := shelf(t)
	s.wait = 200 * time.Millisecond // as in TestOpenFile: only what finds no place waits for it
	content := jpegOf(t, 1)
	ids := map[Kind]int64{Logo: add(t, s, Logo, content), Prescription: add(t, s, Prescription, content), ProductPicture: add(t, s, ProductPicture, content)}
	open := func(kind Kind) (*Opened, error) { return s.Open(t.Context(), who, kind, ids[kind]) }
	send := func(kind Kind, from io.Reader) error {
		_, err := s.Add(context.WithoutCancel(t.Context()), who, kind, from, "file.added", "", refer)
		return err
	}
	for _, c := range []struct {
		full            Kind
		opened, sending int
		free            []Kind
	}{
		{ProductPicture, MostPicturesOpen, MostPicturesStored, []Kind{Logo, Prescription}},
		{Logo, MostOpen, MostStored, []Kind{ProductPicture}},
	} {
		var held []*Opened
		for range c.opened {
			file, err := open(c.full)
			if err != nil {
				t.Fatal("PRD-01/S60", c.full, err)
			}
			held = append(held, file)
		}
		begun, goOn, ends := make(chan struct{}, c.sending), make(chan struct{}), make(chan error, c.sending)
		for range c.sending {
			go func() { ends <- send(c.full, stuck{begun, goOn, bytes.NewReader(content)}) }()
		}
		for range c.sending {
			soon.From(t, "PRD-01/S60 a file that stops on its way", begun)
		}

		if file, err := open(c.full); !errors.Is(err, ErrBusy) || file != nil {
			t.Errorf("PRD-01/S60 one more %s opens than there is room for: %v", c.full, err)
		}
		if err := send(c.full, bytes.NewReader(content)); !errors.Is(err, ErrBusy) {
			t.Errorf("PRD-01/S60 one more %s is stored than there is room for: %v", c.full, err)
		}
		for _, kind := range c.free {
			if file, err := open(kind); err != nil {
				t.Errorf("PRD-01/S60 with every place of a %s taken, a %s does not open: %v", c.full, kind, err)
			} else {
				_ = file.Close()
			}
			if err := send(kind, bytes.NewReader(content)); err != nil {
				t.Errorf("PRD-01/S60 with every place of a %s taken, a %s is not stored: %v", c.full, kind, err)
			}
		}

		_ = held[0].Close()
		file, err := open(c.full)
		if err != nil {
			t.Fatal("PRD-01/S60 there is room again:", err)
		}
		held[0] = file
		close(goOn)
		for range c.sending {
			if err := soon.From(t, "PRD-01/S60 the end of Add", ends); err != nil {
				t.Error("PRD-01/S60", err)
			}
		}
		if err := send(c.full, bytes.NewReader(content)); err != nil {
			t.Error("PRD-01/S60 there is room to store again:", err)
		}
		for _, file := range held {
			_ = file.Close()
		}
	}
}
